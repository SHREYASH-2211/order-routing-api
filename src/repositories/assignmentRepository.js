/**
 * Repository for orders and assignments.
 *
 * Functions:
 *   findOrderById(orderId)        - fetch stored order by order_id
 *   findAssignmentByOrderId(orderId) - fetch assignment by order_id
 *   insertOrder(client, order)    - insert order row (inside transaction)
 *   insertAssignment(client, order, pair) - insert assignment row (inside transaction)
 *   listAssignments({status})     - list all assignments
 *   cancelAssignment(client, id)  - cancel + release driver/truck (inside transaction)
 *   completeAssignment(client, id)- complete + release driver/truck + add hours (inside transaction)
 */
const { query } = require('./db');

async function findOrderById(orderId, client) {
    const { rows } = await (client || { query }).query('SELECT * FROM orders WHERE order_id = $1', [orderId]);
    return rows[0] || null;
}

async function findAssignmentByOrderId(orderId, client) {
    const { rows } = await (client || { query }).query(
        `SELECT a.*, d.name AS driver_name, d.licence_class, d.hazmat_certified, d.rating,
                t.type AS truck_type, t.capacity_kg, t.capacity_m3, t.gvw_kg,
                t.refrigerated, t.hazmat_approved
         FROM assignments a
         JOIN drivers d ON d.driver_id = a.driver_id
         JOIN trucks t ON t.truck_id = a.truck_id
         WHERE a.order_id = $1 ORDER BY a.created_at DESC LIMIT 1`,
        [orderId]
    );
    return rows[0] || null;
}

async function insertOrder(client, order) {
    await client.query(
        `INSERT INTO orders (order_id, customer, pickup_lat, pickup_lon, drop_lat, drop_lon,
                             weight_kg, volume_m3, temp_controlled, hazmat, priority)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
            order.order_id,
            order.customer,
            order.pickup_lat,
            order.pickup_lon,
            order.drop_lat,
            order.drop_lon,
            order.weight_kg,
            order.volume_m3,
            order.temp_controlled,
            order.hazmat,
            order.priority
        ]
    );
}

async function insertAssignment(client, order, pair) {
    await client.query(
        `INSERT INTO assignments (order_id, driver_id, truck_id, depot, total_distance_km,
                                 estimated_hours, status, explanation)
         VALUES ($1, $2, $3, $4, $5, $6, 'open', $7)`,
        [
            order.order_id,
            pair.driver.driver_id,
            pair.truck.truck_id,
            pair.depot,
            pair.total_distance_km,
            pair.estimated_hours,
            pair.explanation
        ]
    );
}

async function listAssignments({ status } = {}) {
    let sql = 'SELECT * FROM assignments';
    const params = [];
    if (status) {
        params.push(status);
        sql += ' WHERE status = $1';
    }
    sql += ' ORDER BY created_at DESC';
    const { rows } = await query(sql, params);
    return rows;
}

/**
 * Cancel an assignment: mark cancelled, release driver and truck.
 * Prevents invalid transitions (completed/cancelled -> cancelled).
 * Must be called inside a transaction with caller holding client.
 */
async function cancelAssignment(client, assignmentId) {
    // Lock assignment row
    const { rows } = await client.query(
        'SELECT * FROM assignments WHERE assignment_id = $1 FOR UPDATE',
        [assignmentId]
    );
    const assignment = rows[0];
    if (!assignment) {
        throw new Error('Assignment not found');
    }
    if (assignment.status !== 'open') {
        throw new Error(`Cannot cancel assignment with status: ${assignment.status}`);
    }

    await client.query(
        `UPDATE assignments SET status = 'cancelled', cancelled_at = NOW() WHERE assignment_id = $1`,
        [assignmentId]
    );
    return { success: true };
}

/**
 * Complete an assignment: mark completed, release driver/truck, add estimated hours to driver.
 * Prevents duplicate completion (already completed/cancelled).
 * Must be called inside a transaction with caller holding client.
 */
async function completeAssignment(client, assignmentId) {
    // Lock assignment row
    const { rows } = await client.query(
        'SELECT * FROM assignments WHERE assignment_id = $1 FOR UPDATE',
        [assignmentId]
    );
    const assignment = rows[0];
    if (!assignment) {
        throw new Error('Assignment not found');
    }
    if (assignment.status !== 'open') {
        throw new Error(`Cannot complete assignment with status: ${assignment.status}`);
    }

    // Lock driver row for hours update
    await client.query('SELECT 1 FROM drivers WHERE driver_id = $1 FOR UPDATE', [assignment.driver_id]);

    // Add estimated trip hours to driver
    await client.query(
        `UPDATE drivers SET hours_driven_today = hours_driven_today + $1 WHERE driver_id = $2`,
        [assignment.estimated_hours, assignment.driver_id]
    );

    // Mark assignment completed
    await client.query(
        `UPDATE assignments SET status = 'completed', completed_at = NOW() WHERE assignment_id = $1`,
        [assignmentId]
    );
    return { success: true };
}

module.exports = {
    findOrderById,
    findAssignmentByOrderId,
    insertOrder,
    insertAssignment,
    listAssignments,
    cancelAssignment,
    completeAssignment
};
