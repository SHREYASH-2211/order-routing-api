/**
 * Order Routing Service
 *
 * Orchestrates: validation -> idempotency check -> routing engine ->
 * assignment creation inside a transaction with row-level locking.
 *
 * Concurrency strategy:
 *   - Route against currently available drivers/trucks (no open assignments).
 *   - In the transaction, lock the chosen driver row, then the truck row
 *     (consistent order: driver first, then truck).
 *   - Re-verify inside the transaction: driver on_duty + no open assignment,
 *     truck available + no open assignment.
 *   - If the re-check fails (someone else took the resource), roll back
 *     and retry the routing from scratch (bounded retries).
 */
const { validateOrder } = require('../validators/orderValidator');
const routingEngine = require('./routingEngine');
const assignmentRepo = require('../repositories/assignmentRepository');
const resourceRepo = require('../repositories/resourceRepository');
const { getClient } = require('../repositories/db');

const MAX_ROUTE_ATTEMPTS = 5;

/**
 * Route a single order.
 * Returns { success, statusCode, body }.
 */
async function routeOrder(order) {
    // --- Input validation (Zod) ---
    const validation = validateOrder(order);
    if (!validation.success) {
        return {
            success: false,
            statusCode: 400,
            body: {
                error: 'Invalid order',
                message: 'Order failed validation',
                details: flattenZodErrors(validation.errors.issues)
            }
        };
    }
    order = validation.value;

    for (let attempt = 0; attempt < MAX_ROUTE_ATTEMPTS; attempt++) {
        let client;
        try {
            client = await getClient();
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [order.order_id]);

            const existingOrder = await assignmentRepo.findOrderById(order.order_id, client);
            if (existingOrder && !ordersMatch(existingOrder, order)) {
                await client.query('ROLLBACK');
                return {
                    success: false,
                    statusCode: 409,
                    body: {
                        error: 'Conflict',
                        message: `Order ID ${order.order_id} already exists with different details`
                    }
                };
            }
            if (existingOrder) {
                const existingAssignment = await assignmentRepo.findAssignmentByOrderId(order.order_id, client);
                if (existingAssignment) {
                    await client.query('COMMIT');
                    return { success: true, statusCode: 200, body: assignmentResponse(existingAssignment, true) };
                }
            }

            const availableDrivers = await resourceRepo.getAvailableDrivers(client);
            const availableTrucks = await resourceRepo.getAvailableTrucks(client);
            const routingResult = routingEngine.routeOrder(order, availableDrivers, availableTrucks);
            if (!routingResult.success) {
                await client.query('ROLLBACK');
                return {
                    success: false,
                    statusCode: 422,
                    body: {
                        error: 'Cannot route order',
                        message: 'No valid driver-truck combination satisfies all routing rules',
                        order_id: order.order_id,
                        reasons: routingResult.reasons
                    }
                };
            }

            const pair = routingResult.pair;
            const driverResult = await client.query(
                'SELECT * FROM drivers WHERE driver_id = $1 FOR UPDATE',
                [pair.driver.driver_id]
            );
            const truckResult = await client.query(
                'SELECT * FROM trucks WHERE truck_id = $1 FOR UPDATE',
                [pair.truck.truck_id]
            );
            const driver = driverResult.rows[0];
            const truck = truckResult.rows[0];
            const driverTaken = await client.query(
                "SELECT 1 FROM assignments WHERE driver_id = $1 AND status = 'open'",
                [pair.driver.driver_id]
            );
            const truckTaken = await client.query(
                "SELECT 1 FROM assignments WHERE truck_id = $1 AND status = 'open'",
                [pair.truck.truck_id]
            );
            if (!driver?.on_duty || !routingEngine.checkDrivingHours(driver, pair.estimated_hours) ||
                driverTaken.rowCount > 0) {
                throw new Error('driver_unavailable');
            }
            if (!truck || truck.status !== 'available' || truckTaken.rowCount > 0) {
                throw new Error('truck_unavailable');
            }

            if (!existingOrder) await assignmentRepo.insertOrder(client, order);
            await assignmentRepo.insertAssignment(client, order, pair);
            await client.query('COMMIT');
            const created = await assignmentRepo.findAssignmentByOrderId(order.order_id, client);
            return {
                success: true,
                statusCode: 200,
                body: assignmentResponse(created)
            };
        } catch (err) {
            if (client) await client.query('ROLLBACK').catch(() => {});
            if (err.message === 'driver_unavailable' || err.message === 'truck_unavailable' ||
                isReservationConflict(err)) {
                continue; // retry routing with fresh state
            }
            console.error('Order routing failed:', err.message);
            return {
                success: false,
                statusCode: 500,
                body: { error: 'Internal server error', message: 'Unable to route order' }
            };
        } finally {
            client?.release();
        }
    }

    return {
        success: false,
        statusCode: 409,
        body: {
            error: 'Conflict',
            message: 'Could not reserve driver/truck: resources were taken by concurrent requests'
        }
    };
}

function isReservationConflict(err) {
    return err.code === '23505' &&
        ['idx_driver_open_unique', 'idx_truck_open_unique', 'idx_order_open_unique']
            .includes(err.constraint);
}

function assignmentResponse(assignment, idempotent = false) {
    const response = {
        order_id: assignment.order_id,
        driver: {
            driver_id: assignment.driver_id,
            name: assignment.driver_name,
            licence_class: assignment.licence_class
        },
        truck: {
            truck_id: assignment.truck_id,
            type: assignment.truck_type
        },
        depot: assignment.depot,
        total_distance_km: assignment.total_distance_km,
        estimated_hours: assignment.estimated_hours,
        assignment_status: assignment.status,
        explanation: assignment.explanation
    };
    if (idempotent) {
        response.idempotent = true;
        response.message = 'Existing assignment returned (idempotent retry)';
    }
    return response;
}

/**
 * Flatten Zod error issues into a map of field -> message.
 */
function flattenZodErrors(zodErrors) {
    const details = {};
    for (const err of zodErrors) {
        const path = err.path.join('.') || '_';
        if (!details[path]) {
            details[path] = err.message;
        }
    }
    return details;
}

/**
 * Compare stored order details with a submitted order for idempotency.
 */
function ordersMatch(storedOrder, submittedOrder) {
    return (
        storedOrder.customer === submittedOrder.customer &&
        Math.abs(parseFloat(storedOrder.pickup_lat) - submittedOrder.pickup_lat) < 1e-9 &&
        Math.abs(parseFloat(storedOrder.pickup_lon) - submittedOrder.pickup_lon) < 1e-9 &&
        Math.abs(parseFloat(storedOrder.drop_lat) - submittedOrder.drop_lat) < 1e-9 &&
        Math.abs(parseFloat(storedOrder.drop_lon) - submittedOrder.drop_lon) < 1e-9 &&
        Math.abs(parseFloat(storedOrder.weight_kg) - submittedOrder.weight_kg) < 1e-9 &&
        Math.abs(parseFloat(storedOrder.volume_m3) - submittedOrder.volume_m3) < 1e-9 &&
        storedOrder.temp_controlled === submittedOrder.temp_controlled &&
        storedOrder.hazmat === submittedOrder.hazmat &&
        storedOrder.priority === submittedOrder.priority
    );
}

/**
 * Route a batch of orders.
 * Express orders first; original order preserved within each priority group.
 * Returns individual results per order.
 */
async function routeBatch(orders) {
    if (!Array.isArray(orders) || orders.length === 0) {
        return {
            success: false,
            statusCode: 400,
            body: { error: 'Invalid batch', message: 'Request body must be a non-empty array of orders' }
        };
    }

    // Stable sort: express first (priority value), preserving input order within each group
    const indexed = orders.map((o, i) => ({ order: o, i }));
    indexed.sort((a, b) => {
        const pa = a.order?.priority === 'express' ? 0 : 1;
        const pb = b.order?.priority === 'express' ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return a.i - b.i;
    });

    const results = [];
    for (const item of indexed) {
        const result = await routeOrder(item.order);
        results.push({
            order_id: item.order?.order_id,
            statusCode: result.statusCode,
            success: result.success,
            body: result.body
        });
    }

    const succeeded = results.filter(r => r.success).length;
    const failed = results.length - succeeded;

    return {
        success: true,
        statusCode: 207,
        body: {
            message: 'Batch routing complete',
            total: results.length,
            succeeded,
            failed,
            results
        }
    };
}

module.exports = {
    routeOrder,
    routeBatch
};
