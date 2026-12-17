/**
 * Repository for drivers and trucks.
 * Handles queries for listing and for routing (availability filtering).
 */
const { query: poolQuery } = require('./db');

function runQuery(client, sql) {
    return (client || { query: poolQuery }).query(sql);
}

/**
 * Get all drivers, optionally filtered to those on duty.
 * @param {boolean} onlyAvailable - filter to on_duty === true
 */
async function getDrivers(onlyAvailable, client) {
    let sql = 'SELECT * FROM drivers';
    if (onlyAvailable) {
        sql += ' WHERE on_duty = true';
    }
    sql += ' ORDER BY driver_id';
    const { rows } = await runQuery(client, sql);
    return rows;
}

/**
 * Get all trucks, optionally filtered to available ones.
 * @param {boolean} onlyAvailable - filter to status === 'available'
 */
async function getTrucks(onlyAvailable, client) {
    let sql = 'SELECT * FROM trucks';
    if (onlyAvailable) {
        sql += ' WHERE status = \'available\'';
    }
    sql += ' ORDER BY truck_id';
    const { rows } = await runQuery(client, sql);
    return rows;
}

/**
 * Get drivers with no open assignment.
 * A driver is "already assigned" if there is an open assignment for it.
 */
async function getAvailableDrivers(client) {
    const { rows } = await runQuery(client, `
        SELECT d.*
        FROM drivers d
        WHERE d.on_duty = true
          AND NOT EXISTS (
            SELECT 1 FROM assignments a
            WHERE a.driver_id = d.driver_id AND a.status = 'open'
          )
        ORDER BY d.driver_id
    `);
    return rows;
}

/**
 * Get trucks with no open assignment.
 */
async function getAvailableTrucks(client) {
    const { rows } = await runQuery(client, `
        SELECT t.*
        FROM trucks t
        WHERE t.status = 'available'
          AND NOT EXISTS (
            SELECT 1 FROM assignments a
            WHERE a.truck_id = t.truck_id AND a.status = 'open'
          )
        ORDER BY t.truck_id
    `);
    return rows;
}

module.exports = {
    getDrivers,
    getTrucks,
    getAvailableDrivers,
    getAvailableTrucks
};
